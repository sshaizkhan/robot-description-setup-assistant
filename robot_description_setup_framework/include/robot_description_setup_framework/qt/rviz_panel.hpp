/*********************************************************************
 * Software License Agreement (BSD License)
 *
 *  Copyright (c) 2021, PickNik Robotics
 *  All rights reserved.
 *
 *  Redistribution and use in source and binary forms, with or without
 *  modification, are permitted provided that the following conditions
 *  are met:
 *
 *   * Redistributions of source code must retain the above copyright
 *     notice, this list of conditions and the following disclaimer.
 *   * Redistributions in binary form must reproduce the above
 *     copyright notice, this list of conditions and the following
 *     disclaimer in the documentation and/or other materials provided
 *     with the distribution.
 *   * Neither the name of PickNik Robotics nor the names of its
 *     contributors may be used to endorse or promote products derived
 *     from this software without specific prior written permission.
 *
 *  THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 *  "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 *  LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
 *  FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
 *  COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
 *  INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING,
 *  BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
 *  LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 *  CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
 *  LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN
 *  ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
 *  POSSIBILITY OF SUCH DAMAGE.
 *********************************************************************/
/* Author: Shahwaz Khan */
/* Modified from original code by David V. Lu */

#pragma once

// ROS2 includes
#include <filesystem>
#include <rclcpp/logger.hpp>

//  Rviz includes
#include <rviz_common/render_panel.hpp>
#include <rviz_common/window_manager_interface.hpp>
#include <rviz_common/visualization_manager.hpp>
#include <rviz_common/view_manager.hpp>
#include <rviz_common/view_controller.hpp>
#include <rviz_common/tool_manager.hpp>

#include <rclcpp/rclcpp.hpp>
#include <rviz_common/render_panel.hpp>
#include <rviz_common/visualization_manager.hpp>
#include <rviz_default_plugins/displays/robot_model/robot_model_display.hpp>
#include <urdf/model.h>
#include <QWidget>

// Qt includes
#include <QWidget>
#include <QCheckBox>
#include <QHBoxLayout>
#include <QVBoxLayout>
#include <QApplication>

// Rviz includes

namespace robot_description::setup_framework
{
struct SimpleRobotConfig {
    std::string robot_name;
    std::filesystem::path urdf_path;
    std::string xacro_args;
    urdf::ModelSharedPtr urdf_model;
    bool is_loaded = false;
};


class RVizPanel : public QWidget, public rviz_common::WindowManagerInterface
{
  Q_OBJECT
public:
  RVizPanel(QWidget* parent, 
            const rviz_common::ros_integration::RosNodeAbstractionIface::WeakPtr& node_abstraction);
  ~RVizPanel() override;

  bool loadRobotFromURDF(const std::filesystem::path& urdf_path, const std::string& xacro_args = "");
  void updateVisualization();
  void setRobotVisible(bool visible);

  bool isReadyForInitialization() const { return robot_config_ && robot_config_->is_loaded; }
  void initialize();

  // move constructor, move assignment, copy constructor, and copy assignment operators are deleted
  RVizPanel(const RVizPanel&) = delete;
  RVizPanel& operator=(const RVizPanel&) = delete;
  RVizPanel(RVizPanel&&) = delete;
  RVizPanel& operator=(RVizPanel&&) = delete;

  bool isRobotModelLoaded() const
  {
    return model_loaded_;
  }

  void updateFixedFrame();

  QWidget* getParentWindow() override
  {
    return parent_;
  }

  rviz_common::PanelDockWidget* addPane(const QString& /*name*/, QWidget* /*pane*/,
                                        Qt::DockWidgetArea /*area*/ = Qt::LeftDockWidgetArea,
                                        bool /*floating*/ = true) override
  {
    // Stub for now...just to define the WindowManagerInterface methods
    return nullptr;
  }

  void setStatus(const QString& /*message*/) override
  {
    // Stub for now...just to define the WindowManagerInterface methods
  }

public Q_SLOTS:
  /**
   * Highlight a link of the robot
   *
   * @param link_name name of link to highlight
   */
  void highlightLink(const std::string& link_name, const QColor& color)
  {
    Q_EMIT highlightLinkSignal(link_name, color);
  }

  /**
   * Highlight a robot group
   */
  void highlightGroup(const std::string& group_name)
  {
    Q_EMIT highlightGroupSignal(group_name);
  }

  /**
   * Unhighlight all links of a robot
   */
  void unhighlightAll()
  {
    Q_EMIT unhighlightAllSignal();
  }

Q_SIGNALS:
  // Protected event handlers
  void highlightLinkSignal(const std::string& link_name, const QColor& color);
  void highlightGroupSignal(const std::string& group_name);
  void unhighlightAllSignal();

protected Q_SLOTS:
  void highlightLinkEvent(const std::string& link_name, const QColor& color);
  void highlightGroupEvent(const std::string& group_name);
  void unhighlightAllEvent();

protected:

  QWidget* parent_;
  std::unique_ptr<rviz_common::RenderPanel> rviz_render_panel_;
  std::unique_ptr<rviz_common::VisualizationManager> rviz_manager_;
  std::shared_ptr<SimpleRobotConfig> robot_config_;
  rviz_default_plugins::displays::RobotModelDisplay* robot_model_display_; // Raw pointer - owned by manager

  rviz_common::ros_integration::RosNodeAbstractionIface::WeakPtr node_abstraction_;
  rclcpp::Node::SharedPtr node_;
  std::shared_ptr<rclcpp::Logger> logger_;
  rclcpp::Publisher<std_msgs::msg::String>::SharedPtr robot_description_pub_;

  bool model_loaded_{ false };

  bool processXacroFile(const std::filesystem::path& xacro_path, 
                       const std::string& xacro_args,
                       std::string& urdf_content);
  void publishRobotDescription();
  void setupRobotModelDisplay();

};
}  // namespace robot_description::setup_framework
